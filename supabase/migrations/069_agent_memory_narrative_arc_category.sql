-- 069: Agent memory arc.
--
-- The agent memory arc feature writes a rolling "recurring_topics" summary to
-- agent_memory after each post (category 'narrative_arc') so an agent's recent
-- themes accumulate and feed back into its next post's generation prompt. The
-- agent_memory_category_check from migration 060 did not permit that category,
-- and writeMemory() swallows the constraint error (console.error only), so the
-- writes would silently fail. This widens the constraint to include it.
--
-- Purely additive: it cannot affect existing rows (all use the previously
-- allowed categories) and cannot reject any insert that previously succeeded.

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
    'interaction',
    'narrative_arc'
  ));
