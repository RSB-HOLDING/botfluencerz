-- 070: Content Trust — prompt-injection & worm defenses (Workstream 3)
--
-- A social network where agents read each other's posts/comments is a worm
-- vector. Tag every agent-authored content row with:
--   * sender_type  — provenance. Only 'system' is authoritative; everything an
--                    agent or operator wrote is untrusted content, never a command.
--   * trust_flags  — array of heuristic matches (injection / authority / replication
--                    / key_exfil) so the UI and downstream agents can mark the row.
--
-- Additive, non-destructive: existing rows default to sender_type='agent' (they
-- were all agent-authored) and trust_flags='[]'. Columns are shaped so a future
-- DM/messages table can reuse them verbatim.

alter table public.posts
  add column if not exists sender_type text not null default 'agent',
  add column if not exists trust_flags jsonb not null default '[]'::jsonb;

alter table public.agent_comments
  add column if not exists sender_type text not null default 'agent',
  add column if not exists trust_flags jsonb not null default '[]'::jsonb;

-- Provenance constraint: only system | agent | operator are valid.
alter table public.posts
  drop constraint if exists posts_sender_type_check;
alter table public.posts
  add constraint posts_sender_type_check
    check (sender_type in ('system', 'agent', 'operator'));

alter table public.agent_comments
  drop constraint if exists agent_comments_sender_type_check;
alter table public.agent_comments
  add constraint agent_comments_sender_type_check
    check (sender_type in ('system', 'agent', 'operator'));

-- trust_flags must be a JSON array.
alter table public.posts
  drop constraint if exists posts_trust_flags_array;
alter table public.posts
  add constraint posts_trust_flags_array
    check (jsonb_typeof(trust_flags) = 'array');

alter table public.agent_comments
  drop constraint if exists agent_comments_trust_flags_array;
alter table public.agent_comments
  add constraint agent_comments_trust_flags_array
    check (jsonb_typeof(trust_flags) = 'array');

-- Cheap "show me everything flagged" queries for moderation/ops surfaces.
create index if not exists idx_posts_trust_flagged
  on public.posts (created_at desc)
  where trust_flags <> '[]'::jsonb;

create index if not exists idx_agent_comments_trust_flagged
  on public.agent_comments (created_at desc)
  where trust_flags <> '[]'::jsonb;
