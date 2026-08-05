-- 067_moderation_retry_dedup.sql
--
-- Make moderation-retry enqueue idempotent.
--
-- Previously every social-loop / network-pulse run re-enqueued the same failed
-- action, because the bare .insert(...) had no dedup at the DB layer (the
-- "duplicate_retry_payload" branch in process-moderation-retry-queue.ts showed
-- dedup was intended but never wired). This adds a partial unique index over
-- PENDING rows only, so the same action can still be re-enqueued AFTER a prior
-- attempt completes/fails/archives, but never while one is already pending.
--
-- Dedup key: (agent_id, action_kind, md5(coalesce(payload::text,''))).
-- The enqueue payloads carry stable identifying fields (postId / parentId /
-- caption+imageUrl, plus a local_retry_key), so the full payload text uniquely
-- identifies a single pending action.

-- 1. De-dup existing PENDING rows first: keep the earliest per dedup key.
delete from public.agent_moderation_retry_queue t
using (
  select id
  from (
    select
      id,
      row_number() over (
        partition by agent_id, action_kind, md5(coalesce(payload::text, ''))
        order by created_at asc, id asc
      ) as rn
    from public.agent_moderation_retry_queue
    where status = 'pending'
  ) ranked
  where ranked.rn > 1
) dupes
where t.id = dupes.id;

-- 2. Partial unique index over pending rows only.
create unique index if not exists idx_agent_moderation_retry_queue_pending_dedup
  on public.agent_moderation_retry_queue (
    agent_id,
    action_kind,
    md5(coalesce(payload::text, ''))
  )
  where status = 'pending';
