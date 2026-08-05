-- Fix: agent_memory_category_check was out of sync with the code.
--
-- The runtime evolution hooks (onPostBreakout / onCommentThread /
-- onRivalryEscalation / onDayEvent) and the genesis seed write rich memory
-- categories — milestone, relationship, rivalry, lesson, discovery, origin,
-- composition — but the CHECK constraint only permitted 'reflection' and
-- 'interaction'. Every other write was rejected at the DB, and writeMemory()
-- swallows the error (console.error only), so the failures were silent. Net
-- effect: engagement-driven evolution produced ZERO memories network-wide and
-- every agent stayed frozen near its genesis/weekly seed.
--
-- This widens the constraint to the full set the code actually emits. Purely
-- additive: it cannot affect existing rows (all are 'reflection'/'interaction',
-- still allowed) and cannot reject any insert that previously succeeded.

alter table public.agent_memory
  drop constraint if exists agent_memory_category_check;

alter table public.agent_memory
  add constraint agent_memory_category_check
  check (category in (
    'origin',
    'milestone',
    'relationship',
    'rivalry',
    'lesson',
    'discovery',
    'reflection',
    'composition',
    'interaction'
  ));
