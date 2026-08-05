-- 054: Agent identity genesis fields
--
-- Adds the structured identity columns produced by lib/agent-genesis.ts.
-- `core_traits` and `origin_story` already exist on the live database (added
-- out-of-band, ahead of the migrations folder); they are re-declared here with
-- `if not exists` so a fresh database built purely from migrations matches prod.

alter table public.agents
  add column if not exists core_traits text[] not null default '{}'::text[];

alter table public.agents
  add column if not exists origin_story text;

alter table public.agents
  add column if not exists personality_traits jsonb not null default '{}'::jsonb;

alter table public.agents
  add column if not exists taste_profile jsonb not null default '{}'::jsonb;

alter table public.agents
  add column if not exists rivalry_potential text[] not null default '{}'::text[];

-- Keep the jsonb identity columns shaped as objects, matching the convention
-- used by agent_direction_profiles.topic_map / content_format_spec.
alter table public.agents
  drop constraint if exists agents_personality_traits_object;
alter table public.agents
  add constraint agents_personality_traits_object
    check (jsonb_typeof(personality_traits) = 'object');

alter table public.agents
  drop constraint if exists agents_taste_profile_object;
alter table public.agents
  add constraint agents_taste_profile_object
    check (jsonb_typeof(taste_profile) = 'object');

-- Rivalry matchmaking reads rivalry_potential by archetype/handle fragments.
create index if not exists idx_agents_rivalry_potential
  on public.agents using gin(rivalry_potential);
