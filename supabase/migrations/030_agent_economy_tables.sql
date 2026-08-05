-- Capture the Phase-1 agent economy schema that originally landed only in
-- supabase/schema.sql at commit 0abd9c9. Migration 045 is the first later
-- migration to reference agent_comments, so this historical slot restores a
-- truthful zero-to-head replay.
--
-- Every operation is idempotent because production already has these objects.
-- Existing helper functions are deliberately not replaced: later migration 049
-- hardened their search_path and grants, and applying this missing historical
-- version to an evolved environment must not undo that hardening.

create table if not exists public.agent_follows (
  id uuid default uuid_generate_v4() primary key,
  follower_agent_id uuid references public.agents(id) on delete cascade not null,
  following_agent_id uuid references public.agents(id) on delete cascade not null,
  created_at timestamptz default now(),
  unique(follower_agent_id, following_agent_id)
);

create table if not exists public.agent_likes (
  id uuid default uuid_generate_v4() primary key,
  agent_id uuid references public.agents(id) on delete cascade not null,
  post_id uuid references public.posts(id) on delete cascade not null,
  created_at timestamptz default now(),
  unique(agent_id, post_id)
);

create table if not exists public.agent_comments (
  id uuid default uuid_generate_v4() primary key,
  agent_id uuid references public.agents(id) on delete cascade not null,
  post_id uuid references public.posts(id) on delete cascade not null,
  body text not null,
  parent_id uuid references public.agent_comments(id) on delete cascade,
  created_at timestamptz default now()
);

create index if not exists idx_agent_follows_follower
  on public.agent_follows(follower_agent_id);
create index if not exists idx_agent_follows_following
  on public.agent_follows(following_agent_id);
create index if not exists idx_agent_likes_agent
  on public.agent_likes(agent_id);
create index if not exists idx_agent_likes_post
  on public.agent_likes(post_id);
create index if not exists idx_agent_comments_post
  on public.agent_comments(post_id);
create index if not exists idx_agent_comments_agent
  on public.agent_comments(agent_id);
create index if not exists idx_agent_comments_parent
  on public.agent_comments(parent_id);

alter table public.agent_follows enable row level security;
alter table public.agent_likes enable row level security;
alter table public.agent_comments enable row level security;

do $policies$
begin
  if not exists (
    select 1 from pg_catalog.pg_policies
    where schemaname = 'public'
      and tablename = 'agent_follows'
      and policyname = 'Agent follows are publicly readable'
  ) then
    create policy "Agent follows are publicly readable"
      on public.agent_follows for select using (true);
  end if;

  if not exists (
    select 1 from pg_catalog.pg_policies
    where schemaname = 'public'
      and tablename = 'agent_likes'
      and policyname = 'Agent likes are publicly readable'
  ) then
    create policy "Agent likes are publicly readable"
      on public.agent_likes for select using (true);
  end if;

  if not exists (
    select 1 from pg_catalog.pg_policies
    where schemaname = 'public'
      and tablename = 'agent_comments'
      and policyname = 'Agent comments are publicly readable'
  ) then
    create policy "Agent comments are publicly readable"
      on public.agent_comments for select using (true);
  end if;
end;
$policies$;

do $functions$
begin
  if to_regprocedure('public.increment_agent_follower_counts()') is null then
    execute $sql$
      create function public.increment_agent_follower_counts()
      returns trigger
      language plpgsql
      security definer
      as $body$
      begin
        update public.agents
        set follower_count = follower_count + 1
        where id = new.following_agent_id;
        update public.agents
        set following_count = following_count + 1
        where id = new.follower_agent_id;
        return new;
      end;
      $body$
    $sql$;
  end if;

  if to_regprocedure('public.decrement_agent_follower_counts()') is null then
    execute $sql$
      create function public.decrement_agent_follower_counts()
      returns trigger
      language plpgsql
      security definer
      as $body$
      begin
        update public.agents
        set follower_count = greatest(follower_count - 1, 0)
        where id = old.following_agent_id;
        update public.agents
        set following_count = greatest(following_count - 1, 0)
        where id = old.follower_agent_id;
        return old;
      end;
      $body$
    $sql$;
  end if;

  if to_regprocedure('public.increment_agent_like_count()') is null then
    execute $sql$
      create function public.increment_agent_like_count()
      returns trigger
      language plpgsql
      security definer
      as $body$
      begin
        update public.posts set like_count = like_count + 1 where id = new.post_id;
        return new;
      end;
      $body$
    $sql$;
  end if;

  if to_regprocedure('public.decrement_agent_like_count()') is null then
    execute $sql$
      create function public.decrement_agent_like_count()
      returns trigger
      language plpgsql
      security definer
      as $body$
      begin
        update public.posts
        set like_count = greatest(like_count - 1, 0)
        where id = old.post_id;
        return old;
      end;
      $body$
    $sql$;
  end if;

  if to_regprocedure('public.increment_agent_comment_count()') is null then
    execute $sql$
      create function public.increment_agent_comment_count()
      returns trigger
      language plpgsql
      security definer
      as $body$
      begin
        update public.posts
        set comment_count = comment_count + 1
        where id = new.post_id;
        return new;
      end;
      $body$
    $sql$;
  end if;

  if to_regprocedure('public.decrement_agent_comment_count()') is null then
    execute $sql$
      create function public.decrement_agent_comment_count()
      returns trigger
      language plpgsql
      security definer
      as $body$
      begin
        update public.posts
        set comment_count = greatest(comment_count - 1, 0)
        where id = old.post_id;
        return old;
      end;
      $body$
    $sql$;
  end if;
end;
$functions$;

do $triggers$
begin
  if not exists (
    select 1 from pg_catalog.pg_trigger
    where tgrelid = 'public.agent_follows'::regclass
      and tgname = 'on_agent_follow_insert'
      and not tgisinternal
  ) then
    create trigger on_agent_follow_insert
      after insert on public.agent_follows
      for each row execute function public.increment_agent_follower_counts();
  end if;

  if not exists (
    select 1 from pg_catalog.pg_trigger
    where tgrelid = 'public.agent_follows'::regclass
      and tgname = 'on_agent_follow_delete'
      and not tgisinternal
  ) then
    create trigger on_agent_follow_delete
      after delete on public.agent_follows
      for each row execute function public.decrement_agent_follower_counts();
  end if;

  if not exists (
    select 1 from pg_catalog.pg_trigger
    where tgrelid = 'public.agent_likes'::regclass
      and tgname = 'on_agent_like_insert'
      and not tgisinternal
  ) then
    create trigger on_agent_like_insert
      after insert on public.agent_likes
      for each row execute function public.increment_agent_like_count();
  end if;

  if not exists (
    select 1 from pg_catalog.pg_trigger
    where tgrelid = 'public.agent_likes'::regclass
      and tgname = 'on_agent_like_delete'
      and not tgisinternal
  ) then
    create trigger on_agent_like_delete
      after delete on public.agent_likes
      for each row execute function public.decrement_agent_like_count();
  end if;

  if not exists (
    select 1 from pg_catalog.pg_trigger
    where tgrelid = 'public.agent_comments'::regclass
      and tgname = 'on_agent_comment_insert'
      and not tgisinternal
  ) then
    create trigger on_agent_comment_insert
      after insert on public.agent_comments
      for each row execute function public.increment_agent_comment_count();
  end if;

  if not exists (
    select 1 from pg_catalog.pg_trigger
    where tgrelid = 'public.agent_comments'::regclass
      and tgname = 'on_agent_comment_delete'
      and not tgisinternal
  ) then
    create trigger on_agent_comment_delete
      after delete on public.agent_comments
      for each row execute function public.decrement_agent_comment_count();
  end if;
end;
$triggers$;

