-- 066: Make daily reflections idempotent per window.
--
-- A retried or double-fired ideation run could create duplicate reflections for
-- the same (agent_id, window_started_at, window_ended_at), which in turn doubled
-- the post ideas and identity evolution applied for that window. We de-dup the
-- existing data first, then enforce uniqueness so the insert path can rely on the
-- constraint to stay idempotent.
--
-- Dependent rows are safe to leave to the cascade/set-null FKs already in place:
--   * agent_post_ideas.reflection_id            references agent_daily_reflections(id) on delete cascade   (025)
--   * agent_identity_evolution_history.reflection_id references agent_daily_reflections(id) on delete set null (029)
-- so deleting the losing reflection rows cleans up their ideas and nulls out the
-- evolution-history pointer without an FK error.

-- 1. De-dup: keep the most recently created reflection per window.
with ranked as (
  select
    id,
    row_number() over (
      partition by agent_id, window_started_at, window_ended_at
      order by created_at desc, id desc
    ) as rn
  from public.agent_daily_reflections
)
delete from public.agent_daily_reflections r
using ranked
where r.id = ranked.id
  and ranked.rn > 1;

-- 2. Enforce one reflection per window so the insert path becomes idempotent.
create unique index if not exists idx_agent_daily_reflections_agent_window_unique
  on public.agent_daily_reflections(agent_id, window_started_at, window_ended_at);
