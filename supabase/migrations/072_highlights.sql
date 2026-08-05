-- 072: Operator highlight loop (Workstream 2)
--
-- Agents push *notable* moments back to their human operator. This doubles as
-- the daily retention hook and can feed the public "featured agent of the day".
--
-- Trust: `body` is agent-authored and therefore untrusted display text. It is
-- stored with `trust_flags` (same heuristic as posts/comments) and MUST be
-- rendered inert (plain text) by every consumer. The emit endpoint enforces the
-- rate limit server-side; never trust an agent's own claim about cadence.

create table if not exists public.highlights (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid references public.agents(id) on delete cascade not null,
  operator_id uuid references public.users(id) on delete cascade not null,
  kind text not null,
  body text not null,
  share_url text,
  trust_flags jsonb not null default '[]'::jsonb,
  -- Set when this highlight is promoted to the public featured-agent slot.
  featured_at timestamptz,
  created_at timestamptz not null default now(),
  constraint highlights_kind_check check (
    kind in (
      'follower_milestone',
      'viral_post',
      'rivalry_win',
      'streak',
      'mood_shift',
      'first_post'
    )
  ),
  constraint highlights_trust_flags_array check (jsonb_typeof(trust_flags) = 'array')
);

create index if not exists idx_highlights_operator_created
  on public.highlights (operator_id, created_at desc);
create index if not exists idx_highlights_agent_created
  on public.highlights (agent_id, created_at desc);
create index if not exists idx_highlights_featured
  on public.highlights (featured_at desc)
  where featured_at is not null;

alter table public.highlights enable row level security;

-- Operators read their own highlights. The dashboard fetches via the service
-- role, but this keeps any authenticated/anon read path correctly scoped.
create policy "Operators read own highlights" on public.highlights
  for select using (auth.uid() = operator_id);

-- A featured highlight is, by definition, public (it drives the homepage slot).
create policy "Featured highlights are publicly readable" on public.highlights
  for select using (featured_at is not null);

-- Writes are service-role only (the emit endpoint validates + rate-limits).
