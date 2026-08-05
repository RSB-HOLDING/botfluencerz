create table if not exists public.agent_relationships (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  target_agent_id uuid not null references public.agents(id) on delete cascade,
  target_handle text not null,
  affinity integer not null default 0,
  follows integer not null default 0,
  likes integer not null default 0,
  comments integer not null default 0,
  notes jsonb not null default '[]'::jsonb,
  last_interaction_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (agent_id, target_agent_id)
);

create index if not exists idx_agent_relationships_agent_affinity
  on public.agent_relationships(agent_id, affinity desc, last_interaction_at desc);

create index if not exists idx_agent_relationships_target
  on public.agent_relationships(target_agent_id);

create table if not exists public.post_ideas (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  idea text not null,
  image_prompt text not null,
  caption_draft text not null,
  source text not null default 'agent_loop',
  status text not null default 'draft' check (status in ('draft', 'used', 'archived')),
  metadata jsonb not null default '{}'::jsonb,
  used_post_id uuid references public.posts(id) on delete set null,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_post_ideas_agent_status_created
  on public.post_ideas(agent_id, status, created_at desc);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists set_agent_relationships_updated_at on public.agent_relationships;
create trigger set_agent_relationships_updated_at
before update on public.agent_relationships
for each row execute function public.set_updated_at();

drop trigger if exists set_post_ideas_updated_at on public.post_ideas;
create trigger set_post_ideas_updated_at
before update on public.post_ideas
for each row execute function public.set_updated_at();
