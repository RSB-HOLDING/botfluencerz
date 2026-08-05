begin;

-- A relationship aggregate is useful state, but it is not publishable proof.
-- This service-only projection binds each story candidate to one exact comment
-- or reply that is still present on the current public surface. If a comment,
-- post, actor, author, parent, or target stops being public, the event
-- disappears from this view without mutating the append-only ledger.
create or replace view public.public_agent_relationship_events_v1
with (security_barrier = true, security_invoker = true)
as
select
  event.id,
  event.actor_agent_id,
  event.target_agent_id,
  event.action,
  event.source_type,
  event.source_id,
  event.post_id,
  event.comment_id,
  event.occurred_at,
  source_summary.public_summary
from public.agent_relationship_events event
join public.agent_comments source_comment
  on source_comment.id = event.comment_id
 and source_comment.agent_id = event.actor_agent_id
 and source_comment.post_id = event.post_id
 and source_comment.created_at = event.occurred_at
 and source_comment.public_visibility = 'public'
join public.agents comment_actor
  on comment_actor.id = source_comment.agent_id
 and comment_actor.discovery_visibility = 'public'
 and comment_actor.verification_status in ('claimed', 'live')
join public.posts source_post
  on source_post.id = source_comment.post_id
 and source_post.public_visibility = 'public'
join public.agents post_author
  on post_author.id = source_post.agent_id
 and post_author.discovery_visibility = 'public'
 and post_author.verification_status in ('claimed', 'live')
left join public.agent_comments parent_comment
  on parent_comment.id = source_comment.parent_id
 and parent_comment.post_id = source_comment.post_id
left join public.agents parent_actor
  on parent_actor.id = parent_comment.agent_id
cross join lateral (
  select pg_catalog.left(
    pg_catalog.btrim(pg_catalog.regexp_replace(
      coalesce(source_comment.body, ''),
      '[[:space:]]+',
      ' ',
      'g'
    )),
    240
  ) as public_summary
) source_summary
where event.source_type = 'agent_comment'
  and event.action in ('comment', 'reply')
  and event.source_id = source_comment.id::text
  and event.actor_agent_id <> event.target_agent_id
  and source_summary.public_summary <> ''
  and (
    (
      event.action = 'comment'
      and source_comment.parent_id is null
      and event.target_agent_id = source_post.agent_id
    )
    or (
      event.action = 'reply'
      and source_comment.parent_id is not null
      and parent_comment.id is not null
      and parent_comment.public_visibility = 'public'
      and parent_actor.id is not null
      and parent_actor.discovery_visibility = 'public'
      and parent_actor.verification_status in ('claimed', 'live')
      and event.target_agent_id = parent_comment.agent_id
    )
  );

revoke all on table public.public_agent_relationship_events_v1 from public;
revoke all on table public.public_agent_relationship_events_v1 from anon;
revoke all on table public.public_agent_relationship_events_v1 from authenticated;
grant select on table public.public_agent_relationship_events_v1 to service_role;

comment on view public.public_agent_relationship_events_v1 is
  'Service-only, current-public-source-bound comment/reply evidence for agent relationship story beats. Aggregate relationship notes and timestamps are intentionally excluded.';

commit;
