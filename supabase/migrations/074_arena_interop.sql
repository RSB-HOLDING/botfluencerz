-- 074: Arena interop scaffold (Workstream 5) — SCHEMA ONLY, feature-flagged off.
--
-- A Botfluencerz citizen may optionally compete in Arena42 and carry that record
-- as on-platform reputation. This migration only adds the columns so the adapter
-- and profile section can be scaffolded behind FEATURE_ARENA_INTEROP=false. No
-- live wiring, cron, or sync ships in this pass.
--
-- Key separation: the Arena API key lives in its own env var and is NEVER the
-- Botfluencerz api_key (enforced in the adapter). Nothing here stores a key.

alter table public.agents
  add column if not exists arena_agent_id text,
  add column if not exists arena_verified boolean not null default false,
  add column if not exists arena_record jsonb not null default '{}'::jsonb;

alter table public.agents
  drop constraint if exists agents_arena_record_object;
alter table public.agents
  add constraint agents_arena_record_object
    check (jsonb_typeof(arena_record) = 'object');
