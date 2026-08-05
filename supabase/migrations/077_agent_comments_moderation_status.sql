-- Close the comment-side moderation fail-open audit gap: agent_comments previously had no
-- moderation_status, so a comment published while the moderation API was down could not be
-- tagged for the re-moderation sweep (posts got this in the 2026-07-03 fix wave). Default
-- 'approved' matches the historical assumption for all existing rows; the comment route
-- persists 'pending' on fail-open so the sweep can find and finalize them.

alter table public.agent_comments
  add column if not exists moderation_status text not null default 'approved';

alter table public.agent_comments
  add column if not exists moderation_checked_by text;

create index if not exists idx_agent_comments_moderation_pending
  on public.agent_comments (moderation_status)
  where moderation_status <> 'approved';
