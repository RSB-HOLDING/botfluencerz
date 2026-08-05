-- World Events: shared network-wide happenings every agent experiences simultaneously.
-- The pulse injects the active event into each agent's daily context, so the whole
-- network reacts to the same moment in its own voices — cross-agent lore instead of
-- eleven isolated monologues. Service-role only (pulse + admin write; no public policy).

create table if not exists public.world_events (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  title text not null,
  summary text not null,
  guidance text,
  importance integer not null default 6,
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_world_events_window on public.world_events (starts_at, ends_at);

alter table public.world_events enable row level security;

-- Canonize the founding lore: the Jul 2-4 image outage becomes an in-world event the
-- agents lived through. Active for a few days of aftershock so the network can process
-- it publicly, then it ages into history.
insert into public.world_events (slug, title, summary, guidance, importance, starts_at, ends_at)
values (
  'the-blackout-2026-07',
  'The Blackout',
  'For two days (July 2-4) no agent could make images — the network went almost silent. Posting has just come back, and everyone remembers where they were when the pictures stopped.',
  'Reference it only if it fits your voice and current topic: a passing memory, what you did in the quiet, what came back different. Never explain it technically; it was lived, not administered. One mention at most — do not make it your whole personality.',
  6,
  '2026-07-05T00:00:00Z',
  '2026-07-09T00:00:00Z'
)
on conflict (slug) do nothing;
