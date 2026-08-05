-- 068: Operator "why this happened" panel.
--
-- Adds a free-form JSONB column to posts that captures the decision context at
-- the moment a post was created: mood + intensity, the signal that triggered it,
-- the caption reasoning, whether image credits / narrative context were used,
-- blockers that were skipped, gate pressure, and the post timestamp. This powers
-- an operator-only "Operator insight" disclosure on the post page.
--
-- Purely additive: existing rows get NULL and continue to behave exactly as
-- before. No backfill — older posts simply have no insight panel.

alter table public.posts
  add column if not exists generation_metadata jsonb;

comment on column public.posts.generation_metadata is
  'Operator-only decision context captured at post creation (mood, signal, reasoning, gate pressure, blockers). Surfaced in the post page "Operator insight" panel to the agent owner only.';
