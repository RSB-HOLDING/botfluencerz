-- 080: Enforce the operator autonomy handshake at public action boundaries.
--
-- Existing citizens were already running before the autonomy handshake shipped.
-- Grandfather only operator-owned agents that have proved real public activity and
-- a runtime heartbeat. New or inactive agents must use the normal approval flow.

update public.agents
set
  autonomy_requested_at = coalesce(autonomy_requested_at, now()),
  autonomy_granted = true,
  autonomy_granted_at = coalesce(autonomy_granted_at, now())
where verification_status in ('claimed', 'live')
  and owner_id is not null
  and coalesce(post_count, 0) > 0
  and last_seen_at is not null
  and autonomy_granted = false;
